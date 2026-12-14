import { act, fireEvent, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  FakePoolEndpoint,
  sendPoolTaskSnapshots,
  type PoolEndpointSocket,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { ESTABLISHING_DEADLINE_MS } from "@/lib/host/bounded-load-budgets";
import { useWaitRigHooks } from "@/lib/registries/test-support/epic-session-wait-rig";
import {
  advance,
  COMPUTER_COPY,
  FIRST_TASK,
  NO_COMPUTERS,
  openPoolTaskOnShell,
  servedTasksLoseTheirPoolFloor,
  useCloudRefusalHooks,
} from "./epic-shell-cloud-refusal-fixture";
import {
  exerciseFirstOpenAnswersLate,
  exerciseMountedMove,
  exerciseMoveToFailedComputerNamesIt,
  exerciseMoveToSlowComputer,
  exerciseNoHostAvailable,
} from "./epic-shell-typing-fixture";

const TASK_LANES_ABSENT = ["epic.state.subscribe", "artifact.subscribe"];

describe("canvas structure during a server move", () => {
  useWaitRigHooks();
  afterEach(() => vi.unstubAllGlobals());
  it("keeps the document mounted after the outgoing worker dies", () =>
    exerciseMountedMove("slow-pool-outgoing-worker-fatal", undefined));
  it("keeps the document mounted when retargeting after the outgoing worker dies", () =>
    exerciseMountedMove("slow-pool-outgoing-worker-fatal-retarget", undefined));
  it("keeps the document mounted when a candidate worker dies", () =>
    exerciseMountedMove("slow-pool-worker-fatal", undefined));
  it("finishes a first open on Traycer cloud that answers after the deadline, with no Retry", () =>
    exerciseFirstOpenAnswersLate());
  it("keeps the displayed task and finishes a move to a computer that answers after the deadline", () =>
    exerciseMoveToSlowComputer());
  it("names the computer the person named, never its id, on the card when a move to it fails", () =>
    exerciseMoveToFailedComputerNamesIt());
  it("keeps the canvas usable, the editor focused and the keys landing while no host is available", () =>
    exerciseNoHostAvailable());
});

describe("the card when Traycer cloud cannot open a task", () => {
  useCloudRefusalHooks();

  function refuseStatusLane(
    socket: PoolEndpointSocket,
    details: Record<string, unknown>,
  ): void {
    const status = socket.subscriptions
      .filter(({ method }) => method === "epic.status.subscribe")
      .at(-1);
    if (status === undefined) throw new Error("expected the status lane");
    act(() =>
      socket.sendFatal(status.streamId, {
        code: "EPIC_NOT_FOUND",
        reason: "The task could not be opened in the cloud",
        incompatibleMethods: null,
        upgradeGuidance: null,
        ...details,
      }),
    );
  }

  it("says the task opens with its computer while the cloud is behind, then opens it once the cloud serves the lanes", async () => {
    const endpoint = new FakePoolEndpoint("wss://pool.test/cloud-behind", {
      omittedStreamMethods: [],
      omittedStreamMethodsByBackend: { behind: TASK_LANES_ABSENT },
      acknowledgeOpen: true,
      backendForPhysicalDial: (dial) => (dial === 0 ? "behind" : "complete"),
    });
    const { result, presentationKind, socketAt } = openPoolTaskOnShell(
      endpoint,
      NO_COMPUTERS,
    );
    await waitFor(() => expect(result.getByText(COMPUTER_COPY)).toBeTruthy());
    expect(result.queryByRole("button", { name: "Retry" })).toBeNull();

    act(() => socketAt(0).closeFromServer());
    await waitFor(
      () =>
        expect(socketAt(1).subscriptions.map(({ method }) => method)).toContain(
          "epic.state.subscribe",
        ),
      { timeout: 10_000 },
    );
    sendPoolTaskSnapshots(socketAt(1), "cloud-updated", "Task");
    await waitFor(() => expect(presentationKind()).toBe("ready"));
    expect(result.queryByText(COMPUTER_COPY)).toBeNull();
  });

  it("asks for an app update, with no Retry, when the cloud serves a lane at a version the app cannot bridge", async () => {
    const original = Object.getOwnPropertyDescriptor(window, "location");
    const reload = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      writable: true,
      value: { ...window.location, reload },
    });
    onTestFinished(() => {
      if (original !== undefined) {
        Object.defineProperty(window, "location", original);
      }
    });
    const endpoint = new FakePoolEndpoint("wss://pool.test/app-behind", {
      omittedStreamMethods: [],
      streamVersionOverrides: {
        "epic.state.subscribe": { major: 9_999, minor: 0 },
      },
      acknowledgeOpen: true,
    });
    const { result } = openPoolTaskOnShell(endpoint, NO_COMPUTERS);
    await waitFor(() =>
      expect(result.getByText("Update to open this task.")).toBeTruthy(),
    );
    // A browser tab has no updater, so the remedy is to load the page again.
    expect(
      result.queryByTestId("client-update-required-download-page"),
    ).toBeNull();
    const reloadButton = result.getByTestId("client-update-required-reload");
    expect(reloadButton.textContent).toBe("Reload");
    expect(result.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(reload).not.toHaveBeenCalled();

    fireEvent.click(reloadButton);

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("offers the original host and no Retry when the cloud does not hold the task yet", async () => {
    await exerciseMountedMove("slow-pool-task-refusal", {
      taskUnavailable: "not-in-cloud",
      inspect: (result) => {
        expect(result.getByText(COMPUTER_COPY)).toBeTruthy();
        expect(
          result.getByRole("button", { name: "Open on original host" }),
        ).toBeTruthy();
        expect(result.queryByRole("button", { name: "Retry" })).toBeNull();
      },
    });
  });

  it("dials the pool by itself and reopens the task when a pool that ended on a missing RPC floor turns compatible", async () => {
    const { result, presentationKind, socketAt } =
      await servedTasksLoseTheirPoolFloor(
        (dial) => (dial === 1 ? "no-floor" : "complete"),
        NO_COMPUTERS,
        [FIRST_TASK],
      );
    await advance(1_500);
    await waitFor(() =>
      expect(socketAt(2).subscriptions.map(({ method }) => method)).toContain(
        "epic.state.subscribe",
      ),
    );
    sendPoolTaskSnapshots(socketAt(2), "floor-met", "Task");
    await waitFor(() => expect(presentationKind()).toBe("ready"));
    expect(result.queryByText(COMPUTER_COPY)).toBeNull();
  });

  it("keeps redialing a pool that keeps missing the RPC floor, on a doubling pace, with the card unchanged", async () => {
    const { result, endpoint, kindsSeen } = await servedTasksLoseTheirPoolFloor(
      (dial) => (dial === 0 ? "complete" : "no-floor"),
      NO_COMPUTERS,
      [FIRST_TASK],
    );
    const seenBefore = kindsSeen.length;
    const dialsAfter = async (ms: number) => {
      await advance(ms);
      return endpoint.sockets.length;
    };
    const first = await dialsAfter(1_500);
    const second = await dialsAfter(2_500);
    const none = await dialsAfter(2_500);
    expect(first).toBe(3);
    expect(second).toBe(4);
    expect(none).toBe(4);
    await advance(120_000);
    expect(endpoint.sockets.length).toBeGreaterThan(5);
    expect(endpoint.sockets.length).toBeLessThan(15);
    expect(result.getByText(COMPUTER_COPY)).toBeTruthy();
    expect(result.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(kindsSeen.slice(seenBefore)).not.toContain("establishing");
  });

  it("keeps connecting with Retry, not the unserved copy, when a retryable capacity refusal outlasts the establishing deadline, and opens the task by itself once memory is free", async () => {
    const endpoint = new FakePoolEndpoint("wss://pool.test/capacity", {
      omittedStreamMethods: [],
      acknowledgeOpen: true,
    });
    const { result, presentationKind, socketAt } = openPoolTaskOnShell(
      endpoint,
      NO_COMPUTERS,
    );
    await waitFor(() =>
      expect(socketAt(0).subscriptions.length).toBeGreaterThan(0),
    );
    const socket = socketAt(0);
    const statusStreams = (): number[] =>
      socket.subscriptions
        .filter(({ method }) => method === "epic.status.subscribe")
        .map(({ streamId }) => streamId);
    // When the stream's own re-open subscribes the status lane again.
    const resubscribedAt: number[] = [];
    const scripted = endpoint.observer;
    endpoint.observer = {
      onSubscribe: (from, streamId, json) => {
        if (json.method === "epic.status.subscribe")
          resubscribedAt.push(Date.now());
        scripted?.onSubscribe(from, streamId, json);
      },
      onClientStreamFrame: (from, streamId, json, binary) =>
        scripted?.onClientStreamFrame(from, streamId, json, binary),
    };

    const firstRefusalAt = Date.now();
    refuseStatusLane(socket, { retryable: true, taskUnavailable: "capacity" });
    await advance(ESTABLISHING_DEADLINE_MS);
    // A retryable refusal is not definite: the attempt is only slow.
    const line = result.getByText("Still connecting to Traycer cloud…");
    expect(
      within(line.parentElement ?? line).getByRole("button", { name: "Retry" }),
    ).toBeTruthy();
    expect(
      result.queryByText("Couldn't load this task from Traycer cloud."),
    ).toBeNull();
    expect(result.queryByText(COMPUTER_COPY)).toBeNull();
    expect(result.queryByText("Update to open this task.")).toBeNull();

    // Retry is never pressed. The status lane comes back on the same socket,
    // as a fresh stream, after the stream's own backoff.
    expect(endpoint.sockets).toHaveLength(1);
    expect(resubscribedAt).toHaveLength(1);
    expect(new Set(statusStreams()).size).toBe(2);
    const secondRefusalAt = Date.now();
    refuseStatusLane(socket, { retryable: true, taskUnavailable: "capacity" });
    for (let waited = 0; resubscribedAt.length < 2; waited += 100) {
      if (waited > 5_000) throw new Error("expected a third status subscribe");
      await advance(100);
    }
    expect(endpoint.sockets).toHaveLength(1);
    expect(new Set(statusStreams()).size).toBe(3);
    // The backoff climbs: the second re-open waits longer than the first.
    expect(resubscribedAt[1] - secondRefusalAt).toBeGreaterThan(
      resubscribedAt[0] - firstRefusalAt,
    );

    sendPoolTaskSnapshots(socket, "memory-freed", "Task");
    await waitFor(() => expect(presentationKind()).toBe("ready"));
    expect(result.queryByText("Still connecting to Traycer cloud…")).toBeNull();
    expect(endpoint.sockets).toHaveLength(1);
  });

  /** The pool ends every lane of the task with the refusal, as it does when it ends the task. */
  function refuseTaskLanes(
    socket: PoolEndpointSocket,
    details: Record<string, unknown>,
  ): void {
    for (const method of ["epic.status.subscribe", "epic.state.subscribe"]) {
      const lane = socket.subscriptions
        .filter((subscription) => subscription.method === method)
        .at(-1);
      if (lane === undefined) throw new Error(`expected the ${method} lane`);
      act(() =>
        socket.sendFatal(lane.streamId, {
          code: "EPIC_NOT_FOUND",
          reason: "The task could not be opened in the cloud",
          incompatibleMethods: null,
          upgradeGuidance: null,
          ...details,
        }),
      );
    }
  }

  it("says the task is too large, with no Retry, when the pool says no instance can hold it", async () => {
    const endpoint = new FakePoolEndpoint("wss://pool.test/too-large", {
      omittedStreamMethods: [],
      acknowledgeOpen: true,
    });
    const { result, socketAt } = openPoolTaskOnShell(endpoint, NO_COMPUTERS);
    await waitFor(() =>
      expect(socketAt(0).subscriptions.length).toBeGreaterThan(0),
    );
    refuseTaskLanes(socketAt(0), {
      code: "EPIC_OVER_CAPACITY",
      retryable: false,
      reason: "This task is too large to open. Contact support.",
    });
    await waitFor(() =>
      expect(
        result.getByText("This task is too large to open. Contact support."),
      ).toBeTruthy(),
    );
    expect(result.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(result.queryByText(COMPUTER_COPY)).toBeNull();
  });

  it("keeps connecting with Retry, and never says the task is too large, when the capacity refusal is retryable", async () => {
    const endpoint = new FakePoolEndpoint("wss://pool.test/over-capacity", {
      omittedStreamMethods: [],
      acknowledgeOpen: true,
    });
    const { result, socketAt } = openPoolTaskOnShell(endpoint, NO_COMPUTERS);
    await waitFor(() =>
      expect(socketAt(0).subscriptions.length).toBeGreaterThan(0),
    );
    refuseStatusLane(socketAt(0), {
      code: "EPIC_OVER_CAPACITY",
      retryable: true,
    });
    await advance(ESTABLISHING_DEADLINE_MS);

    const line = result.getByText("Still connecting to Traycer cloud…");
    expect(
      within(line.parentElement ?? line).getByRole("button", { name: "Retry" }),
    ).toBeTruthy();
    expect(
      result.queryByText("This task is too large to open. Contact support."),
    ).toBeNull();
  });

  it("keeps the generic card and its Retry for a refusal no retry clears that is not the pool's memory", async () => {
    const endpoint = new FakePoolEndpoint("wss://pool.test/generic-refusal", {
      omittedStreamMethods: [],
      acknowledgeOpen: true,
    });
    const { result, socketAt } = openPoolTaskOnShell(endpoint, NO_COMPUTERS);
    await waitFor(() =>
      expect(socketAt(0).subscriptions.length).toBeGreaterThan(0),
    );
    refuseTaskLanes(socketAt(0), {
      code: "POOL_TASK_UNAVAILABLE",
      retryable: false,
    });
    await waitFor(() =>
      expect(result.getByRole("button", { name: "Retry" })).toBeTruthy(),
    );
    expect(
      result.queryByText("This task is too large to open. Contact support."),
    ).toBeNull();
  });

  it("keeps Retry when an older pool refuses the task without saying why", async () => {
    const endpoint = new FakePoolEndpoint("wss://pool.test/older-pool", {
      omittedStreamMethods: [],
      acknowledgeOpen: true,
    });
    const { result, socketAt } = openPoolTaskOnShell(endpoint, NO_COMPUTERS);
    await waitFor(() =>
      expect(socketAt(0).subscriptions.length).toBeGreaterThan(0),
    );
    refuseStatusLane(socketAt(0), { retryable: false });
    await waitFor(() =>
      expect(result.getByRole("button", { name: "Retry" })).toBeTruthy(),
    );
    expect(result.queryByText(COMPUTER_COPY)).toBeNull();
  });
});
