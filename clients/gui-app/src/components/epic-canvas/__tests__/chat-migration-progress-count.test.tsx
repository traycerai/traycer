import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import type { EpicStatusTransitionFrame } from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { ChatMigrationProgressWindow } from "@/components/epic-canvas/chat-migration-progress-window";
import { ChatMigrationRow } from "@/components/epic-canvas/chat-migration-row";
import {
  chatMigrationProgressLine,
  chatMigrationRowCopy,
  chatMigrationRowState,
  chatMigrationRowStateWhileRunning,
  chatMigrationRowStateWithResult,
  type ChatMigrationRowState,
} from "@/components/epic-canvas/chat-migration-row-state";
import {
  CHAT_MIGRATION_RESULT_SHOWN_MS,
  CHAT_MIGRATION_RUN_SHOW_AFTER_MS,
} from "@/components/epic-canvas/use-chat-migration-run";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  openLaneRig,
  type LaneRig,
} from "@/stores/epics/open-epic/test-support/lane-arm-rig";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";

// How many of the task's old chats are updated, of how many: said by the row
// and the window while a run is shown, for a few seconds after a run this
// window saw ends with nothing left over, and in the leftovers line after one
// that left some. The module state (the runs first seen, the results said)
// outlives a test, so every test names its own host process (`generation`).

const HOST_ID = "progress-count-host";
const EPOCH = "progress-count-epoch";
const SENTENCE = "This task's chats are still being updated.";
const STILL_USABLE = "The task is still usable.";
const SHOW_AFTER = CHAT_MIGRATION_RUN_SHOW_AFTER_MS;
const RESULT_SHOWN = CHAT_MIGRATION_RESULT_SHOWN_MS;
const REAL_SET_TIMEOUT = globalThis.setTimeout;
const REAL_CLEAR_TIMEOUT = globalThis.clearTimeout;

type ResultFrame = Extract<
  EpicStatusTransitionFrame,
  { readonly kind: "chatMigrationResult" }
>;

let rig: LaneRig;
let generation = "";
let generations = 0;
let seq = 0;

async function openTask(): Promise<void> {
  generations += 1;
  generation = `progress-count-generation-${String(generations)}`;
  rig = openLaneRig({ unaries: { ...absentLaneUnaries() } });
  handleHostIds.set(rig.handle, HOST_ID);
  recordNegotiatedHostManifest(HOST_ID, {
    "epic.retryChatMigration": { major: 1, minor: 0 },
  });
  rig.openLaneSockets();
  rig.deliverChatMigrationSnapshot(EPOCH, generation);
  rig.deliverStateSnapshot(EPOCH, "cold", 1);
  await act(() => rig.handle.flush());
}

async function deliver(overrides: Partial<ResultFrame>): Promise<void> {
  seq += 1;
  rig.deliverStatusTransition({
    kind: "chatMigrationResult",
    authorityEpoch: EPOCH,
    generation,
    seq,
    runId: 1,
    quiet: false,
    outcome: "updating",
    reason: null,
    kindlessAreUpdating: true,
    chatCreateReadiness: "ready",
    uncheckedChatIds: [],
    setAsideChatIds: [],
    hasBinaryPayload: false,
    counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
    ...overrides,
  });
  await act(() => rig.handle.flush());
}

/** A snapshot of the same host process, and the restatement the host follows it with. */
async function resnapshotAndRestate(
  restated: Partial<ResultFrame>,
): Promise<void> {
  rig.deliverChatMigrationSnapshot(EPOCH, generation);
  await act(() => rig.handle.flush());
  await deliver(restated);
}

async function elapse(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    // A zero-delay timer runs on the real clock.
    await new Promise<void>((resolve) => {
      REAL_SET_TIMEOUT(resolve, 0);
    });
  });
}

function task(): ReactNode {
  return (
    <EpicSessionContext value={rig.handle}>
      <ChatMigrationProgressWindow />
      <ChatMigrationRow />
    </EpicSessionContext>
  );
}

function rowText(): string | null {
  return screen.queryByTestId("chat-migration-row")?.textContent ?? null;
}

function rowState(): string | null {
  return (
    screen.queryByTestId("chat-migration-row")?.getAttribute("data-state") ??
    null
  );
}

function windowText(): string | null {
  return (
    screen.queryByTestId("chat-migration-progress-window")?.textContent ?? null
  );
}

function runZeroDelayTimersForReal(): void {
  const fakedSet = globalThis.setTimeout;
  const fakedClear = globalThis.clearTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation((callback, delay) =>
    delay === undefined || delay === 0
      ? REAL_SET_TIMEOUT(callback, 0)
      : fakedSet(callback, delay),
  );
  vi.spyOn(globalThis, "clearTimeout").mockImplementation((id) => {
    REAL_CLEAR_TIMEOUT(id);
    fakedClear(id);
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  runZeroDelayTimersForReal();
  useDesktopDialogStore.setState({ reportIssueAvailable: true });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the count's words", () => {
  it.each([
    [{ done: 3, total: 12 }, "3 of 12 chats updated."],
    [{ done: 0, total: 12 }, "0 of 12 chats updated."],
    [{ done: 12, total: 12 }, "12 chats updated."],
    [{ done: 1, total: 1 }, "1 chat updated."],
    [{ done: 0, total: 1 }, "0 of 1 chat updated."],
  ])("%j reads %s", (progress, words) => {
    expect(chatMigrationProgressLine(progress)).toBe(words);
  });

  it("the row's updating copy is the sentence, then the count when the host sends one", () => {
    expect(
      chatMigrationRowCopy({ kind: "updating", progress: null }).text,
    ).toBe(SENTENCE);
    expect(
      chatMigrationRowCopy({
        kind: "updating",
        progress: { done: 3, total: 12 },
      }),
    ).toEqual({
      text: `${SENTENCE} 3 of 12 chats updated.`,
      offersRetry: false,
      report: null,
    });
  });

  it("the updated row says only how many chats were updated, with no retry and no report", () => {
    expect(
      chatMigrationRowCopy({
        kind: "updated",
        progress: { done: 12, total: 12 },
      }),
    ).toEqual({ text: "12 chats updated.", offersRetry: false, report: null });
  });

  it("the leftovers say the count first, then what could not be done", () => {
    const state = chatMigrationRowState(
      doneResult({
        counts: { labelled: 4, unchecked: 1, setAside: 0, waiting: 0 },
        progress: { done: 4, total: 5 },
      }),
      null,
    );
    if (state === null) throw new Error("expected leftovers");

    expect(chatMigrationRowCopy(state).text).toBe(
      "4 of 5 chats updated. 1 chat couldn't be checked.",
    );
    expect(chatMigrationRowCopy(state).offersRetry).toBe(false);
  });

  it("the leftovers say the same as before when the host sends no count", () => {
    const state = chatMigrationRowState(
      doneResult({
        counts: { labelled: 4, unchecked: 1, setAside: 0, waiting: 0 },
      }),
      null,
    );
    if (state === null) throw new Error("expected leftovers");

    expect(chatMigrationRowCopy(state).text).toBe(
      "1 chat couldn't be checked.",
    );
  });
});

function doneResult(patch: Partial<ChatMigrationResult>): ChatMigrationResult {
  return {
    runId: 1,
    quiet: false,
    outcome: "done",
    reason: null,
    kindlessAreUpdating: false,
    chatCreateReadiness: "ready",
    uncheckedChatIds: [],
    setAsideChatIds: [],
    counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
    ...patch,
  };
}

describe("the row's state around a run", () => {
  const PROGRESS = { done: 3, total: 12 };

  it("a run shown replaces the state with updating, and carries the count", () => {
    expect(
      chatMigrationRowStateWhileRunning(null, { progress: PROGRESS }),
    ).toEqual({ kind: "updating", progress: PROGRESS });
  });

  it("the older-computer notice is kept while a run is shown", () => {
    const older: ChatMigrationRowState = {
      kind: "older-computer",
      hostId: "h",
    };

    expect(
      chatMigrationRowStateWhileRunning(older, { progress: PROGRESS }),
    ).toBe(older);
  });

  it("a result is said only where the row would say nothing", () => {
    const done = { done: 12, total: 12 };
    const leftovers: ChatMigrationRowState = {
      kind: "leftovers",
      unchecked: 1,
      setAside: 0,
      canRetry: false,
      progress: PROGRESS,
    };

    expect(chatMigrationRowStateWithResult(null, done)).toEqual({
      kind: "updated",
      progress: done,
    });
    expect(chatMigrationRowStateWithResult(leftovers, done)).toBe(leftovers);
    expect(chatMigrationRowStateWithResult(null, null)).toBeNull();
  });
});

describe("the row and the window as a run goes", () => {
  it("a run shown after a second says the sentence and the count, and moves as the frames come", async () => {
    await openTask();
    render(task());
    await deliver({ runId: 1, progress: { done: 0, total: 12 } });
    await elapse(SHOW_AFTER);

    expect(rowState()).toBe("updating");
    expect(rowText()).toContain(`${SENTENCE} 0 of 12 chats updated.`);
    expect(windowText()).toContain(
      `${SENTENCE} 0 of 12 chats updated. ${STILL_USABLE}`,
    );

    await deliver({ runId: 1, progress: { done: 3, total: 12 } });

    expect(rowText()).toContain("3 of 12 chats updated.");
    expect(windowText()).toContain(
      `${SENTENCE} 3 of 12 chats updated. ${STILL_USABLE}`,
    );

    await deliver({ runId: 1, progress: { done: 11, total: 12 } });

    expect(rowText()).toContain("11 of 12 chats updated.");
    expect(windowText()).toContain("11 of 12 chats updated.");
  });

  it("says the old sentences, and no count, when the host sends none", async () => {
    await openTask();
    render(task());
    await deliver({ runId: 1 });
    await elapse(SHOW_AFTER);

    expect(rowText()).toContain(SENTENCE);
    expect(rowText()).not.toContain("chats updated");
    expect(windowText()).toContain(`${SENTENCE} ${STILL_USABLE}`);
    expect(windowText()).not.toContain("chats updated");
  });

  it("says no count when the host sends a null one", async () => {
    await openTask();
    render(task());
    await deliver({ runId: 1, progress: null });
    await elapse(SHOW_AFTER);

    expect(rowText()).not.toContain("chats updated");
  });
});

describe("the row after a run ends", () => {
  it("a fast run, updating then done 50 ms later and never shown, says '12 chats updated.' for exactly the time set, then nothing", async () => {
    await openTask();
    render(task());
    await deliver({ runId: 1, progress: { done: 0, total: 12 } });
    await elapse(50);
    expect(rowState()).toBeNull();

    await deliver({
      runId: 1,
      outcome: "done",
      kindlessAreUpdating: false,
      counts: { labelled: 12, unchecked: 0, setAside: 0, waiting: 0 },
      progress: { done: 12, total: 12 },
    });

    expect(rowState()).toBe("updated");
    expect(rowText()).toContain("12 chats updated.");
    expect(screen.queryByTestId("chat-migration-updating")).toBeNull();
    expect(screen.queryByTestId("chat-migration-retry")).toBeNull();
    await elapse(RESULT_SHOWN - 1);
    expect(rowState()).toBe("updated");

    await elapse(1);

    expect(rowState()).toBeNull();
  });

  it("a run that was shown and then ends says its result for the time set too", async () => {
    await openTask();
    render(task());
    await deliver({ runId: 1, progress: { done: 5, total: 12 } });
    await elapse(SHOW_AFTER);
    expect(rowState()).toBe("updating");

    await deliver({
      runId: 1,
      outcome: "done",
      kindlessAreUpdating: false,
      counts: { labelled: 12, unchecked: 0, setAside: 0, waiting: 0 },
      progress: { done: 12, total: 12 },
    });

    expect(rowState()).toBe("updated");
    expect(rowText()).toContain("12 chats updated.");
    await elapse(RESULT_SHOWN);
    expect(rowState()).toBeNull();
  });

  it("the same result restated after a snapshot is not said again", async () => {
    await openTask();
    render(task());
    await deliver({ runId: 1, progress: { done: 0, total: 12 } });
    await deliver({
      runId: 1,
      outcome: "done",
      kindlessAreUpdating: false,
      counts: { labelled: 12, unchecked: 0, setAside: 0, waiting: 0 },
      progress: { done: 12, total: 12 },
    });
    await elapse(RESULT_SHOWN);
    expect(rowState()).toBeNull();

    await resnapshotAndRestate({
      runId: 1,
      seq: 1,
      outcome: "done",
      kindlessAreUpdating: false,
      counts: { labelled: 12, unchecked: 0, setAside: 0, waiting: 0 },
      progress: { done: 12, total: 12 },
    });
    await elapse(RESULT_SHOWN * 2);

    expect(rowState()).toBeNull();
  });

  it("a result that arrives on a later open, for a run this window never saw, is not said", async () => {
    await openTask();
    render(task());

    await deliver({
      runId: 1,
      outcome: "done",
      kindlessAreUpdating: false,
      counts: { labelled: 12, unchecked: 0, setAside: 0, waiting: 0 },
      progress: { done: 12, total: 12 },
    });

    expect(rowState()).toBeNull();
    expect(rowText()).toBeNull();
  });

  it("a quiet recheck, or a run that updated nothing, says nothing", async () => {
    await openTask();
    render(task());
    await deliver({ runId: 1, quiet: true, progress: { done: 0, total: 0 } });
    await deliver({
      runId: 1,
      quiet: true,
      outcome: "done",
      kindlessAreUpdating: false,
      progress: { done: 3, total: 3 },
    });
    expect(rowState()).toBeNull();

    await deliver({ runId: 2, progress: { done: 0, total: 2 } });
    await deliver({
      runId: 2,
      outcome: "done",
      kindlessAreUpdating: false,
      progress: { done: 0, total: 2 },
    });

    expect(rowState()).toBeNull();
  });

  it("a run that could not finish is not said as updated, whatever it had done", async () => {
    await openTask();
    render(task());
    await deliver({ runId: 1, progress: { done: 0, total: 12 } });
    await deliver({
      runId: 1,
      outcome: "could-not-finish",
      reason: "storage",
      kindlessAreUpdating: false,
      progress: { done: 5, total: 12 },
    });

    expect(rowState()).toBe("could-not-finish");
    expect(rowText()).not.toContain("chats updated");
  });

  it("leftovers read the count, then what is left over", async () => {
    await openTask();
    render(task());
    await deliver({ runId: 1, progress: { done: 0, total: 5 } });
    await deliver({
      runId: 1,
      outcome: "done",
      kindlessAreUpdating: false,
      uncheckedChatIds: [
        { ownerUserId: "user-1", chatId: "c-5", reason: "no-evidence" },
      ],
      counts: { labelled: 4, unchecked: 1, setAside: 0, waiting: 0 },
      progress: { done: 4, total: 5 },
    });

    expect(rowState()).toBe("leftovers");
    expect(rowText()).toContain(
      "4 of 5 chats updated. 1 chat couldn't be checked.",
    );
  });

  it("leftovers read as before when the host sent no count", async () => {
    await openTask();
    render(task());
    await deliver({ runId: 1 });
    await deliver({
      runId: 1,
      outcome: "done",
      kindlessAreUpdating: false,
      uncheckedChatIds: [
        { ownerUserId: "user-1", chatId: "c-5", reason: "no-evidence" },
      ],
      counts: { labelled: 4, unchecked: 1, setAside: 0, waiting: 0 },
    });

    expect(rowState()).toBe("leftovers");
    expect(rowText()).toContain("1 chat couldn't be checked.");
    expect(rowText()).not.toContain("chats updated");
  });
});

const DONE_ALL: Partial<ResultFrame> = {
  outcome: "done",
  kindlessAreUpdating: false,
};

describe("the result said once, for its time in all", () => {
  it("a row gone at 2 s and drawn again at 2.5 s still says it, and stops 5 s after it was first said, not 7.5", async () => {
    await openTask();
    const first = render(task());
    await deliver({ runId: 1, progress: { done: 0, total: 12 } });
    await deliver({ ...DONE_ALL, runId: 1, progress: { done: 12, total: 12 } });
    expect(rowState()).toBe("updated");
    await elapse(2000);
    first.unmount();
    await elapse(500);

    render(task());

    expect(rowState()).toBe("updated");
    expect(rowText()).toContain("12 chats updated.");
    await elapse(RESULT_SHOWN - 2500 - 1);
    expect(rowState()).toBe("updated");
    await elapse(1);
    expect(rowState()).toBeNull();
  });

  it("a row drawn again after its time is up does not say it again", async () => {
    await openTask();
    const first = render(task());
    await deliver({ runId: 1, progress: { done: 0, total: 12 } });
    await deliver({ ...DONE_ALL, runId: 1, progress: { done: 12, total: 12 } });
    await elapse(1000);
    first.unmount();
    await elapse(10_000);

    render(task());

    expect(rowState()).toBeNull();
    expect(rowText()).toBeNull();
  });

  it("a row drawn again after being gone from the start of its time does not say it again either", async () => {
    await openTask();
    const first = render(task());
    await deliver({ runId: 1, progress: { done: 0, total: 12 } });
    await deliver({ ...DONE_ALL, runId: 1, progress: { done: 12, total: 12 } });
    first.unmount();
    await elapse(RESULT_SHOWN + 1);

    render(task());

    expect(rowState()).toBeNull();
  });

  it("each run's line has its own time", async () => {
    await openTask();
    render(task());
    await deliver({ runId: 1, progress: { done: 0, total: 12 } });
    await deliver({ ...DONE_ALL, runId: 1, progress: { done: 12, total: 12 } });
    await elapse(3000);
    expect(rowText()).toContain("12 chats updated.");

    await deliver({ runId: 2, progress: { done: 12, total: 14 } });
    await deliver({ ...DONE_ALL, runId: 2, progress: { done: 14, total: 14 } });
    expect(rowText()).toContain("14 chats updated.");

    // Run 1's time would be up now; run 2's has just begun.
    await elapse(RESULT_SHOWN - 3000);
    expect(rowText()).toContain("14 chats updated.");
    await elapse(3000 - 1);
    expect(rowState()).toBe("updated");
    await elapse(1);
    expect(rowState()).toBeNull();
  });
});

describe("the result of a run that updated nothing new", () => {
  it("a run first seen with 12 updated and ending with 12 says nothing", async () => {
    await openTask();
    render(task());
    await deliver({ runId: 1, progress: { done: 12, total: 12 } });
    await deliver({ ...DONE_ALL, runId: 1, progress: { done: 12, total: 12 } });

    expect(rowState()).toBeNull();
    expect(rowText()).toBeNull();
  });

  it("a run first seen with 12 updated and ending with 15 says '15 chats updated.'", async () => {
    await openTask();
    render(task());
    await deliver({ runId: 1, progress: { done: 12, total: 15 } });
    await deliver({ runId: 1, progress: { done: 13, total: 15 } });
    await deliver({ ...DONE_ALL, runId: 1, progress: { done: 15, total: 15 } });

    expect(rowState()).toBe("updated");
    expect(rowText()).toContain("15 chats updated.");
  });

  it("counts from the first frame of the run, not a later one", async () => {
    await openTask();
    render(task());
    await deliver({ runId: 1, progress: { done: 10, total: 15 } });
    await deliver({ runId: 1, progress: { done: 15, total: 15 } });
    await deliver({ ...DONE_ALL, runId: 1, progress: { done: 15, total: 15 } });

    expect(rowState()).toBe("updated");
    expect(rowText()).toContain("15 chats updated.");
  });

  it("a run restated after a snapshot of another host process counts from what it had then", async () => {
    await openTask();
    render(task());
    await deliver({ runId: 1, progress: { done: 2, total: 15 } });
    generations += 1;
    generation = `progress-count-generation-${String(generations)}`;
    rig.deliverChatMigrationSnapshot(EPOCH, generation);
    await act(() => rig.handle.flush());
    seq = 0;
    await deliver({ runId: 1, progress: { done: 9, total: 15 } });

    await deliver({ ...DONE_ALL, runId: 1, progress: { done: 9, total: 15 } });
    expect(rowState()).toBeNull();

    await deliver({ runId: 2, progress: { done: 9, total: 15 } });
    await deliver({ ...DONE_ALL, runId: 2, progress: { done: 12, total: 15 } });
    expect(rowText()).toContain("12 of 15 chats updated.");
  });
});
