import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import { act, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetEpicSessionControllerForTests } from "@/lib/registries/epic-session-controller";
import {
  FakePoolEndpoint,
  sendPoolTaskSnapshots,
  type PoolEndpointSocket,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { ESTABLISHING_DEADLINE_MS } from "@/lib/host/bounded-load-budgets";
import { useWaitRigHooks } from "@/lib/registries/test-support/epic-session-wait-rig";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { openPoolTaskOnShell } from "./epic-shell-cloud-refusal-fixture";
import { exerciseMountedMove } from "./epic-shell-typing-fixture";

const COMPUTER_COPY = "Opens when its computer is back.";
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
});

describe("the card when Traycer cloud cannot open a task", () => {
  useWaitRigHooks();
  beforeEach(() => {
    // Reconnect backoff runs on this clock; waitFor advances it while it polls.
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "Date",
      ],
    });
    vi.stubGlobal("jest", { advanceTimersByTime: vi.advanceTimersByTime });
  });
  afterEach(() => {
    __resetEpicSessionControllerForTests();
    useSelectionAuthorityStore.getState().reset();
    vi.unstubAllGlobals();
  });

  function refuseStatusLane(
    socket: PoolEndpointSocket,
    details: Record<string, unknown>,
  ): void {
    const status = socket.subscriptions.find(
      ({ method }) => method === "epic.status.subscribe",
    );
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
    const { result, presentationKind, socketAt } =
      openPoolTaskOnShell(endpoint);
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
    const endpoint = new FakePoolEndpoint("wss://pool.test/app-behind", {
      omittedStreamMethods: [],
      streamVersionOverrides: {
        "epic.state.subscribe": { major: 9_999, minor: 0 },
      },
      acknowledgeOpen: true,
    });
    const { result } = openPoolTaskOnShell(endpoint);
    await waitFor(() =>
      expect(result.getByText("Update to open this task.")).toBeTruthy(),
    );
    expect(
      result.getByTestId("client-update-required-download-page"),
    ).toBeTruthy();
    expect(result.queryByRole("button", { name: "Retry" })).toBeNull();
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

  async function servedTaskLosesItsPoolFloor(
    backendForPhysicalDial: (dial: number) => string,
  ) {
    const endpoint = new FakePoolEndpoint("wss://pool.test/rpc-floor", {
      omittedStreamMethods: [],
      omittedRpcMethodsByBackend: { "no-floor": RELEASED_FLOOR_METHOD_NAMES },
      acknowledgeOpen: true,
      backendForPhysicalDial,
    });
    const shell = openPoolTaskOnShell(endpoint);
    const { result, presentationKind, socketAt } = shell;
    await waitFor(() =>
      expect(socketAt(0).subscriptions.map(({ method }) => method)).toContain(
        "epic.state.subscribe",
      ),
    );
    sendPoolTaskSnapshots(socketAt(0), "before-floor-loss", "Task");
    await waitFor(() => expect(presentationKind()).toBe("ready"));
    act(() => socketAt(0).closeFromServer());
    await waitFor(() => expect(result.getByText(COMPUTER_COPY)).toBeTruthy(), {
      timeout: 10_000,
    });
    expect(result.queryByRole("button", { name: "Retry" })).toBeNull();
    return { ...shell, endpoint };
  }

  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  it("dials the pool by itself and reopens the task when a pool that ended on a missing RPC floor turns compatible", async () => {
    const { result, presentationKind, socketAt } =
      await servedTaskLosesItsPoolFloor((dial) =>
        dial === 1 ? "no-floor" : "complete",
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
    const { result, endpoint, kindsSeen } = await servedTaskLosesItsPoolFloor(
      (dial) => (dial === 0 ? "complete" : "no-floor"),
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

  it("shows Retry, not the unserved copy, when a retryable capacity refusal outlasts the establishing deadline, and Retry opens the task once memory is free", async () => {
    const endpoint = new FakePoolEndpoint("wss://pool.test/capacity", {
      omittedStreamMethods: [],
      acknowledgeOpen: true,
    });
    const { result, presentationKind, socketAt } =
      openPoolTaskOnShell(endpoint);
    await waitFor(() =>
      expect(socketAt(0).subscriptions.length).toBeGreaterThan(0),
    );
    refuseStatusLane(socketAt(0), {
      retryable: true,
      taskUnavailable: "capacity",
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS);
    });
    const retry = await waitFor(() =>
      result.getByRole("button", { name: "Retry" }),
    );
    expect(
      result.getByText("Couldn't load this task from Traycer cloud."),
    ).toBeTruthy();
    expect(result.queryByText(COMPUTER_COPY)).toBeNull();
    expect(result.queryByText("Update to open this task.")).toBeNull();

    fireEvent.click(retry);
    await waitFor(() => expect(presentationKind()).toBe("establishing"));
    await waitFor(() =>
      expect(socketAt(-1).subscriptions.map(({ method }) => method)).toContain(
        "epic.state.subscribe",
      ),
    );
    sendPoolTaskSnapshots(socketAt(-1), "memory-freed", "Task");
    await waitFor(() => expect(presentationKind()).toBe("ready"));
  });

  it("keeps Retry when an older pool refuses the task without saying why", async () => {
    const endpoint = new FakePoolEndpoint("wss://pool.test/older-pool", {
      omittedStreamMethods: [],
      acknowledgeOpen: true,
    });
    const { result, socketAt } = openPoolTaskOnShell(endpoint);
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
