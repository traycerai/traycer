/**
 * A chip click on a task whose artifacts are read through the index lane: the
 * click holds the chat id's record for its own run and opens only once the
 * lane has said no artifact holds the id.
 */
import { waitForPinFrame } from "@/stores/epics/artifact-index/test-support/pin-frame";
import {
  CHAT_A,
  CHAT_A_ID,
  PUBLIC_A,
  answerReference,
  chatInstancesOnCanvas,
  chipOfChatA,
  holdReCheck,
  mocks,
  navigation,
  renderMarkdown,
  statePublicIds,
  toastError,
} from "./agent-reference-chip-harness";
import {
  laneOf,
  openLaneListing,
  replaceInRegistry,
  untilIndexConfirmed,
  untilRecordIs,
  untilUnpinned,
  type LaneListing,
  type LaneListingInput,
} from "@/components/chat/__tests__/agent-record-lane-listing";
import { act, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  HOST_ID,
  OPEN_TASK_ID,
  referencedAgent,
  resolveCalls,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import { AGENT_ARTIFACT_RECORD_WAIT_MS } from "@/components/chat/agent-artifact-record-hold";
import { AGENT_MATCH_UNAVAILABLE_NOTICE } from "@/lib/chats/address-open-notices";

const listings: LaneListing[] = [];

afterEach(() => {
  for (const task of listings.splice(0)) task.dispose();
});

const LIVE_ENTRY = entryOf(CHAT_A_ID, { kind: "spec" });

function laneTask(input: LaneListingInput): LaneListing {
  const task = openLaneListing(input);
  listings.push(task);
  statePublicIds(task.handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
  return task;
}

/** The task's handle replaced in the registry as production does, by one on a lane of its own. */
function replaceTask(task: LaneListing): LaneListing {
  const next = replaceInRegistry(task, {
    epicId: OPEN_TASK_ID,
    hostId: HOST_ID,
    chats: [CHAT_A],
    readsThroughLane: true,
    lane: laneOf([], "queued"),
    register: true,
    arm: "lanes",
  });
  listings.push(next);
  return next;
}

/** The click on the chip of chat A, which the list draws and the host re-checks. */
async function clickChip(task: LaneListing): Promise<void> {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  answerReference(
    referencedAgent({
      taskId: OPEN_TASK_ID,
      chatId: CHAT_A_ID,
      publicId: PUBLIC_A,
    }),
    {},
  );
  renderMarkdown(task.handle, `Ask ${PUBLIC_A} now.`);
  fireEvent.click(await chipOfChatA());
  await waitFor(() => {
    expect(resolveCalls(mocks.request)).toBe(1);
  });
}

/** The host's answer to the click's re-check, held back until released. */
interface HeldResolver {
  readonly release: () => void;
}

/** {@link clickChip}, with the host's re-check asked at once and left unanswered. */
async function clickChipWithResolverHeld(
  task: LaneListing,
): Promise<HeldResolver> {
  answerReference(
    referencedAgent({
      taskId: OPEN_TASK_ID,
      chatId: CHAT_A_ID,
      publicId: PUBLIC_A,
    }),
    {},
  );
  const held = holdReCheck();
  renderMarkdown(task.handle, `Ask ${PUBLIC_A} now.`);
  fireEvent.click(await chipOfChatA());
  await waitFor(() => {
    expect(resolveCalls(mocks.request)).toBe(1);
  });
  return { release: held.release };
}

/** How many `pin` frames the lane's session was sent for the chat id. */
function pinFramesFor(lane: FakeEpicIndexLane): number {
  return lane.session.sentFrames.filter(
    (frame) =>
      frame.kind === "pin" &&
      frame.pins.some((pin) => pin.artifactId === CHAT_A_ID),
  ).length;
}

/** The click's own budget, run out on the fake clock. */
async function runOutTheBudget(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS);
  });
}

/** Part of the click's budget, run on the fake clock: the click is still waiting. */
async function runPartOfTheBudget(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
  });
}

describe("a click on a chat of a task read through the index lane", () => {
  it("refuses, opening no tile, when the lane answers that an artifact holds the chat id", async () => {
    const task = laneTask({
      epicId: OPEN_TASK_ID,
      hostId: HOST_ID,
      chats: [CHAT_A],
      readsThroughLane: true,
      lane: laneOf([LIVE_ENTRY], "sync"),
      register: true,
      arm: "lanes",
    });

    await clickChip(task);

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(AGENT_MATCH_UNAVAILABLE_NOTICE);
    });
    await runOutTheBudget();
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(mocks.openTile).not.toHaveBeenCalled();
  });

  it("opens when the lane answers that no artifact has the chat id", async () => {
    const task = laneTask({
      epicId: OPEN_TASK_ID,
      hostId: HOST_ID,
      chats: [CHAT_A],
      readsThroughLane: true,
      lane: laneOf([], "sync"),
      register: true,
      arm: "lanes",
    });

    await clickChip(task);

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("refuses once the budget runs out on a pin never answered, lets the pin go, and opens nothing on a late answer", async () => {
    const lane = laneOf([], "queued");
    const task = laneTask({
      epicId: OPEN_TASK_ID,
      hostId: HOST_ID,
      chats: [CHAT_A],
      readsThroughLane: true,
      lane,
      register: true,
      arm: "lanes",
    });
    const session = task.session();
    if (session === null) throw new Error("no index session is open");

    await clickChip(task);
    await runPartOfTheBudget();
    expect(toastError).not.toHaveBeenCalled();
    expect(mocks.openTile).not.toHaveBeenCalled();
    await runOutTheBudget();

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(AGENT_MATCH_UNAVAILABLE_NOTICE);
    });
    await waitFor(() => {
      expect(task.isPinned(session, CHAT_A_ID)).toBe(false);
    });
    act(() => {
      lane.flush();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS);
    });
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  it("does not open on the evidence of a session replaced in the middle of the wait", async () => {
    const replaced = laneOf([], "queued");
    const task = laneTask({
      epicId: OPEN_TASK_ID,
      hostId: HOST_ID,
      chats: [CHAT_A],
      readsThroughLane: true,
      lane: replaced,
      register: true,
      arm: "lanes",
    });
    await clickChip(task);
    const next = laneOf([LIVE_ENTRY], "queued");

    task.bind(next);
    act(() => {
      replaced.flush();
    });
    await runPartOfTheBudget();
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    act(() => {
      next.flush();
    });

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(AGENT_MATCH_UNAVAILABLE_NOTICE);
    });
    expect(mocks.openTile).not.toHaveBeenCalled();
  });

  it("refuses at once, well inside the budget, when the task's access is lost in the middle of the wait", async () => {
    const task = laneTask({
      epicId: OPEN_TASK_ID,
      hostId: HOST_ID,
      chats: [CHAT_A],
      readsThroughLane: true,
      lane: laneOf([], "queued"),
      register: true,
      arm: "lanes",
    });
    await clickChip(task);

    act(() => {
      task.handle.store.setState({ accessLost: true });
    });

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledTimes(1);
    });
    expect(mocks.openTile).not.toHaveBeenCalled();
  });

  it("refuses once at the deadline while the re-check is still in flight, and a late pin answer and a late re-check answer open nothing", async () => {
    const lane = laneOf([], "queued");
    const task = laneTask({
      epicId: OPEN_TASK_ID,
      hostId: HOST_ID,
      chats: [CHAT_A],
      readsThroughLane: true,
      lane,
      register: true,
      arm: "lanes",
    });
    const session = task.session();
    if (session === null) throw new Error("no index session is open");
    const resolver = await clickChipWithResolverHeld(task);

    await runOutTheBudget();

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledTimes(1);
    });
    expect(toastError).toHaveBeenCalledWith(AGENT_MATCH_UNAVAILABLE_NOTICE);
    await waitFor(() => {
      expect(task.isPinned(session, CHAT_A_ID)).toBe(false);
    });
    act(() => {
      lane.flush();
      resolver.release();
    });
    await runOutTheBudget();
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(mocks.openTile).not.toHaveBeenCalled();
  });

  it("refuses once, opening nothing, when the task's handle is replaced in the middle of the wait, whatever the old handle's lane says after", async () => {
    const replaced = laneOf([], "queued");
    const task = laneTask({
      epicId: OPEN_TASK_ID,
      hostId: HOST_ID,
      chats: [CHAT_A],
      readsThroughLane: true,
      lane: replaced,
      register: true,
      arm: "lanes",
    });
    const resolver = await clickChipWithResolverHeld(task);

    replaceTask(task);

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledTimes(1);
    });
    act(() => {
      replaced.flush();
      resolver.release();
    });
    await runOutTheBudget();
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
  });

  it("refuses once, opening nothing, when the answers arrive past the deadline though the click's timer has not run", async () => {
    const lane = laneOf([], "queued");
    const task = laneTask({
      epicId: OPEN_TASK_ID,
      hostId: HOST_ID,
      chats: [CHAT_A],
      readsThroughLane: true,
      lane,
      register: true,
      arm: "lanes",
    });
    const resolver = await clickChipWithResolverHeld(task);

    act(() => {
      vi.setSystemTime(Date.now() + AGENT_ARTIFACT_RECORD_WAIT_MS + 1_000);
      lane.flush();
      resolver.release();
    });

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledTimes(1);
    });
    await runOutTheBudget();
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(mocks.openTile).not.toHaveBeenCalled();
  });

  it("refuses once after the decision, opening nothing, and lets the pin go when the click ends, when the lane answers a live artifact during the wait", async () => {
    const lane = laneOf([LIVE_ENTRY], "queued");
    const task = laneTask({
      epicId: OPEN_TASK_ID,
      hostId: HOST_ID,
      chats: [CHAT_A],
      readsThroughLane: true,
      lane,
      register: true,
      arm: "lanes",
    });
    const session = task.session();
    if (session === null) throw new Error("no index session is open");
    await clickChip(task);
    expect(toastError).not.toHaveBeenCalled();

    act(() => {
      lane.flush();
    });

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(task.isPinned(session, CHAT_A_ID)).toBe(false);
    });
    await runOutTheBudget();
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(mocks.openTile).not.toHaveBeenCalled();
  });

  it("asks the host once and gives one notice, opening nothing, for a record already live when the click lands", async () => {
    const task = laneTask({
      epicId: OPEN_TASK_ID,
      hostId: HOST_ID,
      chats: [CHAT_A],
      readsThroughLane: true,
      lane: laneOf([LIVE_ENTRY], "sync"),
      register: true,
      arm: "lanes",
    });
    const releaseHolder = task.handle.holdArtifactRecord(CHAT_A_ID);
    await untilRecordIs(task.handle, CHAT_A_ID, "live");

    await clickChip(task);
    await runOutTheBudget();

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledTimes(1);
    });
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(resolveCalls(mocks.request)).toBe(1);
    releaseHolder();
  });

  it("opens inside its budget on a deleted answer that arrived under no confirmation, through one re-pin once the index is confirmed", async () => {
    const lane = laneOf([], "sync");
    lane.setIndexConfirmed(false);
    lane.remove([markerOf(CHAT_A_ID)]);
    const task = laneTask({
      epicId: OPEN_TASK_ID,
      hostId: HOST_ID,
      chats: [CHAT_A],
      readsThroughLane: true,
      lane,
      register: true,
      arm: "lanes",
    });
    const index = task.session();
    if (index === null) throw new Error("no index session is open");
    await clickChip(task);
    await waitForPinFrame(lane, CHAT_A_ID, 1);
    expect(mocks.openTile).not.toHaveBeenCalled();
    const before = pinFramesFor(lane);

    lane.mode = "queued";
    act(() => {
      lane.setIndexConfirmed(true);
    });
    await waitForPinFrame(lane, CHAT_A_ID, before + 1);
    expect(mocks.openTile).not.toHaveBeenCalled();
    act(() => lane.flush());

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(pinFramesFor(lane) - before).toBe(1);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("refuses once when the wait ran out and a fresh answer lands before the placement: the aborted click places nothing", async () => {
    const lane = laneOf([], "sync");
    const task = laneTask({
      epicId: OPEN_TASK_ID,
      hostId: HOST_ID,
      chats: [CHAT_A],
      readsThroughLane: true,
      lane,
      register: true,
      arm: "lanes",
    });
    const index = task.session();
    if (index === null) throw new Error("no index session is open");
    const releaseHolder = task.handle.holdArtifactRecord(CHAT_A_ID);
    await untilRecordIs(task.handle, CHAT_A_ID, "unknown");
    navigation.beforeOpen = () => {
      vi.setSystemTime(Date.now() + AGENT_ARTIFACT_RECORD_WAIT_MS + 1_000);
      lane.setIndexConfirmed(false);
      lane.setIndexConfirmed(true);
      index.reanswerPin(CHAT_A_ID);
      index.flush();
    };

    await clickChip(task);

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
    releaseHolder();
  });

  describe("a negative answer made stale by a same-epoch drop and restore of the index", () => {
    /** The chat id's pin, answered `unknownId` for a holder of the test's own, then stale. */
    async function staleNegative(): Promise<{
      readonly task: LaneListing;
      readonly lane: FakeEpicIndexLane;
      readonly releaseHolder: () => void;
    }> {
      const lane = laneOf([], "sync");
      const task = laneTask({
        epicId: OPEN_TASK_ID,
        hostId: HOST_ID,
        chats: [CHAT_A],
        readsThroughLane: true,
        lane,
        register: true,
        arm: "lanes",
      });
      const index = task.session();
      if (index === null) throw new Error("no index session is open");
      const releaseHolder = task.handle.holdArtifactRecord(CHAT_A_ID);
      await untilRecordIs(task.handle, CHAT_A_ID, "unknown");
      lane.setIndexConfirmed(false);
      await untilRecordIs(task.handle, CHAT_A_ID, "pending");
      lane.setIndexConfirmed(true);
      await untilIndexConfirmed(index, true);
      return { task, lane, releaseHolder };
    }

    it("is asked once more for a click that shares the pin with a holder that keeps it, and the click opens on the fresh answer inside its budget", async () => {
      const { task, lane, releaseHolder } = await staleNegative();

      await clickChip(task);

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(toastError).not.toHaveBeenCalled();
      expect(pinFramesFor(lane), "the pin, and one re-pin").toBe(2);
      releaseHolder();
    });

    it("lets a click open once the pin was unpinned, the unpin flushed, and the click's pin is answered afresh", async () => {
      const { task, releaseHolder } = await staleNegative();
      const index = task.session();
      if (index === null) throw new Error("no index session is open");
      releaseHolder();
      await untilUnpinned(index, CHAT_A_ID);

      await clickChip(task);

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(toastError).not.toHaveBeenCalled();
    });
  });

  describe("cold, before the worker has installed an arm, with the chat listed and the projection empty", () => {
    it.each([
      {
        name: "the lane undecided",
        readsThroughLane: null,
        decided: (task: LaneListing): void => {
          task.decide(true);
          task.bind(laneOf([LIVE_ENTRY], "sync"));
        },
      },
      {
        name: "the lane chosen and its session not open",
        readsThroughLane: true,
        decided: (task: LaneListing): void => {
          task.bind(laneOf([LIVE_ENTRY], "sync"));
        },
      },
    ])(
      "waits with $name, then refuses on a live pin of the same id",
      async ({ readsThroughLane, decided }) => {
        const task = laneTask({
          epicId: OPEN_TASK_ID,
          hostId: HOST_ID,
          chats: [CHAT_A],
          readsThroughLane,
          lane: null,
          register: true,
          arm: null,
        });
        await clickChip(task);

        await runPartOfTheBudget();
        expect(mocks.openTile).not.toHaveBeenCalled();
        expect(toastError).not.toHaveBeenCalled();
        act(() => {
          decided(task);
        });

        await waitFor(() => {
          expect(toastError).toHaveBeenCalledWith(
            AGENT_MATCH_UNAVAILABLE_NOTICE,
          );
        });
        expect(mocks.openTile).not.toHaveBeenCalled();
      },
    );
  });

  describe("a task that reads its projection", () => {
    it("opens as it always did on a session that does not read through the lane, with no wait", async () => {
      const task = laneTask({
        epicId: OPEN_TASK_ID,
        hostId: HOST_ID,
        chats: [CHAT_A],
        readsThroughLane: false,
        lane: null,
        register: true,
        arm: null,
      });

      await clickChip(task);

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(toastError).not.toHaveBeenCalled();
    });
  });

  describe("the placement re-reads the record the click decided on", () => {
    it.each([
      {
        name: "nothing changes",
        change: (): void => undefined,
        placed: 1,
      },
      {
        name: "a pin turns live",
        change: (_task: LaneListing, lane: FakeEpicIndexLane): void => {
          lane.upsert([LIVE_ENTRY]);
        },
        placed: 0,
      },
      {
        name: "a pin is pending again, its session replaced",
        change: (task: LaneListing): void => {
          task.bind(laneOf([], "queued"));
        },
        placed: 0,
      },
    ])(
      "places $placed tile when $name between the decision and the placement",
      async ({ change, placed }) => {
        const lane = laneOf([], "sync");
        const task = laneTask({
          epicId: OPEN_TASK_ID,
          hostId: HOST_ID,
          chats: [CHAT_A],
          readsThroughLane: true,
          lane,
          register: true,
          arm: "lanes",
        });
        navigation.beforeOpen = () => {
          change(task, lane);
        };

        await clickChip(task);

        await waitFor(() => {
          expect(mocks.openTile).toHaveBeenCalledTimes(1);
        });
        expect(chatInstancesOnCanvas(CHAT_A_ID)).toHaveLength(placed);
      },
    );
  });
  describe("the placement reads a task handle that still serves the task, on the facts as they are", () => {
    it.each([
      {
        name: "loses its confirmation",
        change: (lane: FakeEpicIndexLane): void => {
          lane.setIndexConfirmed(false);
        },
      },
      {
        name: "loses its confirmation and regains it, with no fresh answer for the pin",
        change: (lane: FakeEpicIndexLane): void => {
          lane.setIndexConfirmed(false);
          lane.setIndexConfirmed(true);
        },
      },
    ])(
      "places no tile when the index $name between the decision and the placement",
      async ({ change }) => {
        const lane = laneOf([], "sync");
        const task = laneTask({
          epicId: OPEN_TASK_ID,
          hostId: HOST_ID,
          chats: [CHAT_A],
          readsThroughLane: true,
          lane,
          register: true,
          arm: "lanes",
        });
        navigation.beforeOpen = () => {
          change(lane);
        };

        await clickChip(task);

        await waitFor(() => {
          expect(mocks.openTile).toHaveBeenCalledTimes(1);
        });
        expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
      },
    );

    it.each([
      {
        name: "handle is replaced",
        change: (task: LaneListing): void => {
          replaceTask(task);
        },
      },
      {
        name: "access is lost",
        change: (task: LaneListing): void => {
          task.handle.store.setState({ accessLost: true });
        },
      },
    ])(
      "places no tile when the task's $name between the decision and the placement",
      async ({ change }) => {
        const task = laneTask({
          epicId: OPEN_TASK_ID,
          hostId: HOST_ID,
          chats: [CHAT_A],
          readsThroughLane: true,
          lane: laneOf([], "sync"),
          register: true,
          arm: "lanes",
        });
        navigation.beforeOpen = () => {
          change(task);
        };

        await clickChip(task);

        await waitFor(() => {
          expect(mocks.openTile).toHaveBeenCalledTimes(1);
        });
        expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
      },
    );
  });
});
