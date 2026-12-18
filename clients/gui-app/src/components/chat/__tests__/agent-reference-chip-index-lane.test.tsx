/**
 * A chip click on a task whose artifacts are read through the index lane: the
 * click holds the chat id's record for its own run and opens only once the
 * lane has said no artifact holds the id.
 */
import {
  CHAT_A,
  CHAT_A_ID,
  PUBLIC_A,
  answerReference,
  chatInstancesOnCanvas,
  chipOfChatA,
  mocks,
  navigation,
  renderMarkdown,
  statePublicIds,
  toastError,
} from "./agent-reference-chip-harness";
import {
  laneOf,
  openLaneListing,
  type LaneListing,
  type LaneListingInput,
} from "@/components/chat/__tests__/agent-record-lane-listing";
import { act, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  HOST_ID,
  OPEN_TASK_ID,
  referencedAgent,
  resolveCalls,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import { AGENT_ARTIFACT_RECORD_WAIT_MS } from "@/components/chat/agent-artifact-record-hold";
import { AGENT_MATCH_UNAVAILABLE_NOTICE } from "@/lib/chats/address-open-notices";

let listing: LaneListing | null = null;

afterEach(() => {
  listing?.dispose();
  listing = null;
});

const LIVE_ENTRY = entryOf(CHAT_A_ID, { kind: "spec" });

function laneTask(input: LaneListingInput): LaneListing {
  listing = openLaneListing(input);
  statePublicIds(listing.handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
  return listing;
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
    it.each([
      { name: "a session that does not read through the lane", arm: null },
      { name: "the legacy arm", arm: "legacy" },
    ] as const)(
      "opens as it always did on $name, with no wait",
      async ({ arm }) => {
        const task = laneTask({
          epicId: OPEN_TASK_ID,
          hostId: HOST_ID,
          chats: [CHAT_A],
          readsThroughLane: arm === null ? false : true,
          lane: null,
          register: true,
          arm,
        });

        await clickChip(task);

        await waitFor(() => {
          expect(mocks.openTile).toHaveBeenCalledTimes(1);
        });
        expect(toastError).not.toHaveBeenCalled();
      },
    );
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
});
